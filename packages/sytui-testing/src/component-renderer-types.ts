import type {
  InputInteractionHandlerResult,
  InputInteractionReceipt,
  InputKeyEvent,
  InputMouseAction,
  InputMouseButton,
  InputModifier,
  InputPasteEvent,
  InputResizeEvent,
  InputTextEvent,
  NativeFrameSnapshot,
  NativeInteractionGeometry,
  NativeAnsiSpan,
  NativeSessionDiagnostics,
} from "@sytui/host-node";
import type {
  CommandInvocation,
  CommandDefinition,
  KeymapCompileOptions,
  KeymapInput,
  ResolvedStyleEnvironment,
  ResolvedTheme,
  SceneRenderInteraction,
  StyleStateSnapshot,
  StyleEnvironment,
  StyleLayoutApproximationEvidence,
  StyleTheme,
  UnicodeProfileId,
} from "@sytui/core";
import type {
  AccessibilitySnapshot,
  AccessibilityNode,
  CellFrame,
  SemanticSnapshot,
  SceneSnapshot,
} from "@sytui/spec";
import type {
  RenderContext,
  UIActionHandler,
  UIActionRegistry,
  UIComponent,
  UIElement,
  InputSelection,
} from "@sytui/jsx";
import type {
  TextInputController,
  TextSelectionController,
  TextSelectionSnapshot,
} from "@sytui/controllers";

import type { NativeLayoutEvidence } from "./component-renderer-native-frame.ts";
import type { VirtualClock } from "./scenario.ts";
import type { ComponentTestPerformanceObserver } from "./component-renderer-performance.ts";

export interface ComponentTestViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface ComponentTestInputBinding {
  readonly nodeId: bigint;
  readonly controller: TextInputController;
  readonly multiline?: boolean;
}

export type ComponentTestInputHandler<Event> = (
  event: Event,
) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;

/** Controls whether semantic commands must have an executable test handler. */
export type ComponentTestActionPolicy = "strict" | "allow-unmanaged";

/** Authored keymap input accepted by the component-test facade. */
export interface ComponentTestCompiledKeymap {
  readonly commands: readonly CommandDefinition[];
  readonly inspection: unknown;
  readonly inspect: (...args: never[]) => unknown;
  readonly timeoutMs?: number;
}

export type ComponentTestKeymapInput = KeymapInput | ComponentTestCompiledKeymap;

/** Bounded keymap compiler controls; timeout also configures pending chords. */
export interface ComponentTestKeymapCompileOptions extends KeymapCompileOptions {
  readonly timeoutMs?: number;
}

export interface ComponentTestRendererOptions {
  readonly viewport?: ComponentTestViewport;
  /** Shared monotonic time used to drive deterministic component animation. */
  readonly clock?: VirtualClock;
  /** Initial virtual animation time when no clock is supplied. */
  readonly initialMicros?: string | number;
  readonly sessionGeneration?: bigint;
  readonly routeGeneration?: string;
  readonly unicodeProfile?: UnicodeProfileId;
  readonly themeProfileHash?: string;
  readonly theme?: StyleTheme;
  readonly styleEnvironment?: StyleEnvironment;
  readonly styleState?: StyleStateSnapshot;
  readonly inputSelection?: InputSelection | null;
  readonly focusedNodeId?: bigint | null;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly actions?: Readonly<Record<string, UIActionHandler>>;
  readonly actionRegistry?: UIActionRegistry;
  /** Application commands merged with the rendered scene bindings. */
  readonly keymap?: ComponentTestKeymapInput;
  /** Bounded keymap compiler and pending-chord controls. */
  readonly keymapOptions?: ComponentTestKeymapCompileOptions;
  /** Strict by default; allow-unmanaged is intended for render-only tests. */
  readonly actionPolicy?: ComponentTestActionPolicy;
  readonly inputBindings?: readonly ComponentTestInputBinding[];
  /** Caller-owned renderer-wide text selection state; omitted creates one. */
  readonly textSelection?: TextSelectionController;
  readonly onCommand?: (command: CommandInvocation) => void | Promise<void>;
  readonly onKey?: ComponentTestInputHandler<InputKeyEvent>;
  readonly onText?: ComponentTestInputHandler<InputTextEvent>;
  readonly onPaste?: ComponentTestInputHandler<InputPasteEvent>;
  readonly onResize?: (event: InputResizeEvent) => void | Promise<void>;
  /** Opt-in bounded render/input performance observations for tests. */
  readonly performanceObserver?: ComponentTestPerformanceObserver;
}

export interface ComponentTestOutput {
  readonly scene: SceneSnapshot;
  /** The closed events contract projection for semantic assertions. */
  readonly semantic: SemanticSnapshot;
  readonly semanticSnapshot: SemanticSnapshot;
  readonly accessibility: AccessibilitySnapshot;
  readonly frame: CellFrame;
  readonly cellFrame: CellFrame;
  readonly interaction: SceneRenderInteraction;
  /** Native visual evidence projected alongside the semantic artifacts. */
  readonly rendered: NativeComponentRenderEvidence;
  /** Native commit and geometry evidence used for this public projection. */
  readonly native: ComponentTestNativeOutput;
  readonly textSelection?: TextSelectionSnapshot;
  /** Retained evidence for any non-cell layout approximation applied to a node. */
  readonly styleLayoutApproximations: ReadonlyMap<
    string,
    readonly StyleLayoutApproximationEvidence[]
  >;
}

/** Native visual evidence retained for diagnostics and compatibility queries. */
export interface NativeComponentRenderEvidence {
  readonly accessibility: AccessibilitySnapshot;
  readonly bindings: SceneRenderInteraction["bindings"];
  readonly commandTargets: SceneRenderInteraction["commandTargets"];
  readonly frame: CellFrame;
  readonly focusOrder: SceneRenderInteraction["focusOrder"];
  readonly focusScopes: SceneRenderInteraction["focusScopes"];
  readonly hitRegions: SceneRenderInteraction["hitRegions"];
  readonly layout: NativeLayoutEvidence;
  readonly parents: SceneRenderInteraction["parents"];
  readonly styleEnvironment: ResolvedStyleEnvironment;
  readonly targets: SceneRenderInteraction["targets"];
  readonly theme: ResolvedTheme;
}

/** Internal projection that keeps semantic input next to its native evidence. */
export interface NativeRenderedComponent {
  readonly element: UIElement;
  readonly scene: SceneSnapshot;
  readonly result: NativeComponentRenderEvidence;
  readonly cellFrame: CellFrame;
  readonly interaction: SceneRenderInteraction;
}

export type ComponentTestNativeOutput = Readonly<{
  readonly acknowledgement: Readonly<{
    readonly accepted: boolean;
    readonly transaction: string;
    readonly queued: number;
    readonly woke: boolean;
  }>;
  readonly applied: Readonly<{
    readonly transaction: string;
    readonly sessionGeneration: string;
    readonly sceneRevision: string;
    readonly rootEpoch: string;
    readonly columns: number;
    readonly rows: number;
    readonly frame?: string;
    readonly geometry?: NativeInteractionGeometry;
    readonly nativeFrame?: NativeFrameSnapshot;
    readonly ansiSpans?: readonly NativeAnsiSpan[];
  }>;
  readonly geometry?: NativeInteractionGeometry;
  readonly output: Uint8Array;
  /** Number of commit-framed native output chunks drained for this commit. */
  readonly outputWriteCalls?: number;
  /** Whether this commit requested a full-frame repaint. */
  readonly fullFrame?: boolean;
  readonly diagnostics: NativeSessionDiagnostics;
}>;

export interface ComponentTestSnapshot {
  readonly status: "active" | "disposed" | "failed";
  readonly revision: bigint;
  readonly output: ComponentTestOutput | null;
  readonly error: ComponentTestError | null;
}

export type ComponentTestErrorCode =
  | "component-test-disposed"
  | "component-test-invalid-input"
  | "component-test-render-failed"
  | "component-test-interaction-failed";

export interface ComponentTestError {
  readonly code: ComponentTestErrorCode;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly cause: Readonly<{
    readonly kind: "error" | "unknown";
    readonly name: string;
    readonly message: string | null;
    readonly redacted: true;
  }> | null;
  readonly redacted: true;
}

export type ComponentTestResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: ComponentTestError }>;

/** A stateful fixture the harness renders and re-renders when it notifies. */
export interface ComponentTestSource<State> {
  getSnapshot(): State;
  subscribe(listener: () => void): () => void;
  render(state: State, context?: RenderContext): UIElement;
  dispose(): void;
}

/**
 * A `@sytui/react` root. The harness renders the frames the root commits and
 * unmounts the root when the renderer is disposed.
 */
export interface ComponentTestReactRoot {
  readonly actionRegistry: UIActionRegistry;
}

export type ComponentTestInput<State = unknown> =
  | UIElement
  | UIComponent
  | ComponentTestSource<State>
  | ComponentTestReactRoot;

export interface ComponentTestUserEvent {
  keyboard(
    input:
      | string
      | Readonly<{ readonly key: string; readonly modifiers?: readonly InputModifier[] }>,
  ): Promise<ComponentTestResult<InputInteractionReceipt>>;
  /** Send a bounded text input event through the focused application route. */
  type(text: string): Promise<ComponentTestResult<InputInteractionReceipt>>;
  /** Replace the focused bound text input value through its user-edit route. */
  fill(text: string): Promise<ComponentTestResult<InputInteractionReceipt>>;
  paste(text: string): Promise<ComponentTestResult<InputInteractionReceipt>>;
  text(text: string): Promise<ComponentTestResult<InputInteractionReceipt>>;
  pointer(input: ComponentTestPointerInput): Promise<ComponentTestResult<InputInteractionReceipt>>;
  click(
    column: number,
    row: number,
    options?: Readonly<{
      readonly button?: Exclude<InputMouseButton, "none">;
      readonly modifiers?: readonly InputModifier[];
    }>,
  ): Promise<ComponentTestResult<InputInteractionReceipt>>;
  /** Click the center of an accessibility-backed match with visible bounds. */
  clickTarget(
    target: ComponentTestScreenMatch,
    options?: Readonly<{
      readonly button?: Exclude<InputMouseButton, "none">;
      readonly modifiers?: readonly InputModifier[];
    }>,
  ): Promise<ComponentTestResult<InputInteractionReceipt>>;
  resize(
    input: ComponentTestViewport | number,
    rows?: number,
  ): Promise<ComponentTestResult<InputInteractionReceipt>>;
  flush(): Promise<ComponentTestResult<ComponentTestOutput>>;
  idle(): Promise<ComponentTestResult<null>>;
}

export type ComponentTestTextMatcher = string | RegExp;

export interface ComponentTestTextQueryOptions {
  /** String matchers are exact by default; set false for a substring match. */
  readonly exact?: boolean;
}

export interface ComponentTestRoleQueryOptions {
  readonly name?: ComponentTestTextMatcher;
}

/** A node admitted by the accessibility projection, or a visible text fallback. */
export interface ComponentTestScreenMatch {
  readonly nodeId: string | null;
  readonly role: AccessibilityNode["role"] | null;
  readonly name: string | null;
  readonly text: string;
  readonly node: AccessibilityNode | null;
}

export interface ComponentTestWaitOptions {
  /** Maximum number of microtask-bounded attempts. */
  readonly attempts?: number;
}

export interface ComponentTestWaitForTextOptions
  extends ComponentTestTextQueryOptions, ComponentTestWaitOptions {}

export interface ComponentTestScreen {
  /** Current visible text projection, without trailing blank rows or columns. */
  readonly text: string;
  captureText(): string;
  /** Return the currently focused semantic node ID, or null when focus is absent. */
  queryFocused(): string | null;
  getByText(
    text: ComponentTestTextMatcher,
    options?: ComponentTestTextQueryOptions,
  ): ComponentTestScreenMatch;
  queryByText(
    text: ComponentTestTextMatcher,
    options?: ComponentTestTextQueryOptions,
  ): ComponentTestScreenMatch | null;
  queryByRole(
    role: AccessibilityNode["role"],
    options?: ComponentTestRoleQueryOptions,
  ): ComponentTestScreenMatch | null;
  getByRole(
    role: AccessibilityNode["role"],
    options?: ComponentTestRoleQueryOptions,
  ): ComponentTestScreenMatch;
  /** Assert the focused semantic node ID, including an explicit no-focus state. */
  assertFocus(expected: string | null): void;
  waitFor<Value>(
    assertion: () => Value | Promise<Value>,
    options?: ComponentTestWaitOptions,
  ): Promise<Value>;
  waitForText(
    text: ComponentTestTextMatcher,
    options?: ComponentTestWaitForTextOptions,
  ): Promise<ComponentTestScreenMatch>;
}

export interface ComponentTestPointerInput {
  readonly column: number;
  readonly row: number;
  readonly action?: InputMouseAction;
  readonly button?: InputMouseButton;
  readonly delta?: -1 | 0 | 1;
  readonly modifiers?: readonly InputModifier[];
}
