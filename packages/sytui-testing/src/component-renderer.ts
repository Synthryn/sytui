import { prepareWithPredictedFocus } from "./component-renderer-prediction.ts";
import {
  NativeLayoutProbe,
  type InputInteractionReceipt,
  type InputModifier,
  type InputMouseButton,
  type InputParserEvent,
} from "@sytui/host-node";
import type {
  AccessibilitySnapshot,
  CellFrame,
  SemanticSnapshot,
  SceneSnapshot,
} from "@sytui/spec";
import { type UIComponent, type UIElement } from "@sytui/jsx";
import { TextSelectionController } from "@sytui/controllers";

import type {
  ComponentTestCompiledKeymap,
  ComponentTestError,
  ComponentTestErrorCode,
  ComponentTestInput,
  ComponentTestInputBinding,
  ComponentTestNativeOutput,
  ComponentTestOutput,
  ComponentTestPointerInput,
  ComponentTestRendererOptions,
  ComponentTestResult,
  ComponentTestScreen,
  ComponentTestSnapshot,
  ComponentTestSource,
  ComponentTestUserEvent,
  ComponentTestViewport,
} from "./component-renderer-types.ts";
import * as performanceInternal from "./component-renderer-performance-internal.ts";
import {
  checkedComponentTestKeymap,
  mergeComponentTestKeymap,
} from "./component-renderer-keymap.ts";
import { createScreen } from "./component-renderer-screen.ts";
import {
  causeCode,
  ComponentTestActionHandlerMissing,
  ComponentTestRendererException,
  errorRecord,
  failure,
  inputError,
  missingOutputError,
  success,
} from "./component-renderer-errors.ts";
import { elementFromInput, outputFor, sourceFromInput } from "./component-renderer-helpers.ts";
import { ComponentTestInteraction } from "./component-renderer-interaction.ts";
import { MeasuredScrollContext } from "./component-renderer-measured-scroll.ts";
import {
  createComponentTestInputBindingManager,
  type ComponentTestInputBindingManager,
} from "./component-renderer-input-attachments.ts";
import { canonicalInputNodeIdsFor, prepareComponentRender } from "./component-renderer-commit.ts";
import { NativeComponentRenderer } from "./component-renderer-native.ts";
import { ComponentSelectionPresentation, selectionOutput } from "./component-renderer-selection.ts";
import {
  checkedActionPolicy,
  checkedViewport,
  createComponentTestClock,
  DEFAULT_COMPONENT_TEST_ROUTE_GENERATION,
  DEFAULT_COMPONENT_TEST_VIEWPORT,
} from "./component-renderer-options.ts";
import { ComponentTestSemanticTrace } from "./component-renderer-semantic.ts";
import { createUserEvent } from "./component-renderer-user-event.ts";
import type { VirtualClock } from "./scenario.ts";

export class ComponentTestRenderer<State = unknown> {
  readonly #options: ComponentTestRendererOptions;
  readonly clock: VirtualClock;
  readonly #source: ComponentTestSource<State | null> | null;
  #interaction!: ComponentTestInteraction;
  #element: UIElement | null;
  #output: ComponentTestOutput | null = null;
  #error: ComponentTestError | null = null;
  #status: ComponentTestSnapshot["status"] = "active";
  #revision = 0n;
  #viewport: ComponentTestViewport;
  #dirty = false;
  #lifecycleOnlyDirty = false;
  readonly #selectionPaint = new ComponentSelectionPresentation();
  #scheduled: Promise<void> | null = null;
  #sourceUnsubscribers: (() => void)[] = [];
  #disposed = false;
  #constructing = true;
  readonly #semanticTrace = new ComponentTestSemanticTrace();
  #native: NativeComponentRenderer | null = null;
  readonly #layoutProbe = new NativeLayoutProbe();
  readonly #scroll = new MeasuredScrollContext(
    (viewport) => !this.#disposed && this.#viewport === viewport,
    () => this.#native?.customSurfaceAdmission,
    () => ({
      probe: this.#layoutProbe,
      style: {
        theme: this.#options.theme,
        styleEnvironment: this.#options.styleEnvironment,
        styleState: this.#options.styleState,
        unicodeProfile: this.#options.unicodeProfile,
      },
    }),
  );
  readonly #inputBindingManager: ComponentTestInputBindingManager;
  #inputBindings: readonly ComponentTestInputBinding[];
  #keymap: ComponentTestCompiledKeymap | null = null;
  #keymapTimeoutMs: number | undefined;
  readonly textSelection: TextSelectionController;
  constructor(input: ComponentTestInput<State>, options: ComponentTestRendererOptions = {}) {
    this.#options = Object.freeze({
      ...options,
      actionPolicy: checkedActionPolicy(options.actionPolicy),
    });
    this.clock = createComponentTestClock(options);
    this.#inputBindingManager = createComponentTestInputBindingManager(options.inputBindings ?? []);
    this.#inputBindings = this.#inputBindingManager.bindings();
    this.textSelection = options.textSelection ?? new TextSelectionController();
    const source = sourceFromInput<State>(input);
    this.#source = source;
    try {
      this.#sourceUnsubscribers.push(this.clock.subscribe(() => this.#markDirty()));
      const configuredKeymap = checkedComponentTestKeymap(options.keymap, options.keymapOptions);
      this.#keymap = configuredKeymap.keymap;
      this.#keymapTimeoutMs = configuredKeymap.timeoutMs;
      this.#viewport = checkedViewport(options.viewport ?? DEFAULT_COMPONENT_TEST_VIEWPORT);
      if (
        options.focusedNodeId !== undefined &&
        options.focusedNodeId !== null &&
        typeof options.focusedNodeId !== "bigint"
      ) {
        throw new ComponentTestRendererException(
          inputError(
            "render.focus",
            ["a non-negative uint64 node ID or null"],
            [String(options.focusedNodeId)],
            "focus an admitted semantic node or leave the option unset",
          ),
        );
      }
      if (
        options.focusedNodeId !== undefined &&
        options.focusedNodeId !== null &&
        (options.focusedNodeId < 0n || options.focusedNodeId > 18_446_744_073_709_551_615n)
      ) {
        throw new ComponentTestRendererException(
          inputError(
            "render.focus",
            ["a non-negative uint64 node ID or null"],
            [String(options.focusedNodeId)],
            "focus an admitted semantic node or leave the option unset",
          ),
        );
      }
      this.#element = source === null ? elementFromInput(input, options.props) : null;
      this.#native = new NativeComponentRenderer(
        this.#options.sessionGeneration ?? 1n,
        this.#options.unicodeProfile,
      );
      const interaction = new ComponentTestInteraction({
        captureInteractionError: (operation, received, cause) =>
          this.captureInteractionError(operation, received, cause),
        captureResizeFailure: (error) => this.#captureFailure(error),
        flush: () => this.#flushNow(),
        getInputBindings: () => this.#inputBindings,
        getOutput: () => this.#output,
        getScene: () => this.scene,
        isConstructing: () => this.#constructing,
        keymapTimeoutMs: this.#keymapTimeoutMs,
        markDirty: (lifecycleOnly) => this.#markDirty(false, lifecycleOnly),
        markDirtyIfDynamic: () => this.#markDirtyIfDynamic(),
        onReceipt: (receipt) => this.#recordReceipt(receipt),
        ...this.#selectionPaint.callbacks(this.textSelection, () => this.#markDirty(true)),
        options: this.#options,
        requireActive: (operation) => this.requireActive(operation),
        routeGeneration: options.routeGeneration ?? DEFAULT_COMPONENT_TEST_ROUTE_GENERATION,
        setViewport: (viewport) => {
          this.#viewport = viewport;
        },
        viewport: this.#viewport,
      });
      this.#interaction = interaction;
      if (source !== null)
        this.#sourceUnsubscribers.push(source.subscribe(() => this.#markDirty()));
      const rendered = this.#commitRender("render.create");
      if (!rendered.ok) throw new ComponentTestRendererException(rendered.error);
      this.#constructing = false;
    } catch (cause: unknown) {
      this.#disposeConstructionResources();
      if (cause instanceof ComponentTestRendererException) throw cause;
      throw new ComponentTestRendererException(
        errorRecord(
          "component-test-render-failed",
          "render.create",
          ["a component that renders a complete semantic and frame output"],
          [causeCode(cause)],
          "repair the component or renderer options before retrying",
          cause,
        ),
      );
    }
  }

  get snapshot(): ComponentTestSnapshot {
    return Object.freeze({
      error: this.#error,
      output: this.#output,
      revision: this.#revision,
      status: this.#status,
    });
  }

  get output(): ComponentTestOutput {
    if (this.#output === null) throw new ComponentTestRendererException(missingOutputError());
    return this.#output;
  }

  get scene(): SceneSnapshot {
    return this.output.scene;
  }

  get semantic(): SemanticSnapshot {
    return this.output.semantic;
  }

  get accessibility(): AccessibilitySnapshot {
    return this.output.accessibility;
  }

  get frame(): CellFrame {
    return this.output.frame;
  }

  get cellFrame(): CellFrame {
    return this.output.cellFrame;
  }

  get native(): ComponentTestNativeOutput {
    return this.output.native;
  }

  get user(): ComponentTestUserEvent {
    return createUserEvent(this);
  }

  get screen(): ComponentTestScreen {
    return createScreen(this);
  }

  rerender(input: UIElement | UIComponent): ComponentTestResult<ComponentTestOutput> {
    const active = this.requireActive("render.rerender");
    if (!active.ok) return active;
    if (this.#source !== null) {
      return failure(
        inputError(
          "render.rerender",
          ["a renderer created from a UIElement or UIComponent"],
          ["a stateful test source"],
          "update the test source snapshot and notify its subscribers instead",
        ),
      );
    }
    try {
      this.#lifecycleOnlyDirty = false;
      this.#selectionPaint.clear();
      const candidate = elementFromInput(input, this.#options.props);
      return this.#commitRender("render.rerender", candidate);
    } catch (cause: unknown) {
      return this.captureError("render.rerender", "component-test-invalid-input", cause);
    }
  }

  async flush(): Promise<ComponentTestResult<ComponentTestOutput>> {
    return this.#flushNow();
  }

  async #flushNow(): Promise<ComponentTestResult<ComponentTestOutput>> {
    const active = this.requireActive("render.flush");
    if (!active.ok) return active;
    const resizeError = await this.#interaction.waitForResizeCallbacks();
    if (resizeError !== null) return failure(resizeError);
    while (this.#scheduled !== null) await this.#scheduled;
    const settled = this.requireActive("render.flush");
    if (!settled.ok) return settled;
    if (this.#dirty || this.#selectionPaint.pending) {
      const rendered = this.#commitRender("render.flush");
      if (!rendered.ok) return rendered;
    }
    return this.#output === null
      ? this.captureError("render.flush", "component-test-render-failed", null)
      : success(this.#output);
  }

  async idle(): Promise<ComponentTestResult<null>> {
    return this.#idleNow();
  }

  async #idleNow(): Promise<ComponentTestResult<null>> {
    const active = this.requireActive("render.idle");
    if (!active.ok) return active;
    const resizeError = await this.#interaction.waitForResizeCallbacks();
    if (resizeError !== null) return failure(resizeError);
    while (this.#scheduled !== null) await this.#scheduled;
    const settled = this.requireActive("render.idle");
    if (!settled.ok) return settled;
    if (this.#dirty || this.#selectionPaint.pending) {
      const rendered = this.#commitRender("render.idle");
      if (!rendered.ok) return rendered;
    }
    return success(null);
  }

  dispose(): ComponentTestResult<null> {
    if (this.#disposed) return success(null);
    this.#disposed = true;
    this.#selectionPaint.clear();
    this.#status = "disposed";
    this.#dirty = false;
    const causes = this.#disposeSubscriptions();
    causes.push(...(this.#interaction?.disposeSubscriptions() ?? []));
    try {
      this.#layoutProbe.dispose();
      this.#native?.dispose();
    } catch (cause: unknown) {
      causes.push(cause);
    }
    if (this.#options.textSelection === undefined) this.textSelection.dispose();
    this.#options.performanceObserver?.dispose();
    this.#native = null;
    this.#inputBindingManager.dispose();
    try {
      this.#source?.dispose();
    } catch (error: unknown) {
      causes.push(error);
    }
    if (causes.length > 0) {
      const cause = causes.length === 1 ? causes[0] : new AggregateError(causes);
      const error = errorRecord(
        "component-test-interaction-failed",
        "render.dispose",
        ["non-throwing renderer cleanup callbacks"],
        [causeCode(cause)],
        "repair cleanup callbacks before disposing the renderer again",
        cause,
      );
      this.#error = error;
      return failure(error);
    }
    return success(null);
  }

  async dispatch(event: InputParserEvent): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.#interaction.dispatch(event);
  }

  async dispatchKey(
    input:
      | string
      | Readonly<{ readonly key: string; readonly modifiers?: readonly InputModifier[] }>,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.#interaction.dispatchKey(input);
  }

  async dispatchPaste(text: string): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.#interaction.dispatchPaste(text);
  }

  async dispatchText(text: string): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.#interaction.dispatchText(text);
  }

  async dispatchFill(text: string): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.#interaction.dispatchFill(text);
  }

  async dispatchPointer(
    input: ComponentTestPointerInput,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.#interaction.dispatchPointer(input);
  }

  async dispatchClick(
    column: number,
    row: number,
    options: Readonly<{
      readonly button?: Exclude<InputMouseButton, "none">;
      readonly modifiers?: readonly InputModifier[];
    }> = {},
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.#interaction.dispatchClick(column, row, options);
  }

  async dispatchResize(
    input: ComponentTestViewport | number,
    rows?: number,
  ): Promise<ComponentTestResult<InputInteractionReceipt>> {
    return this.#interaction.dispatchResize(input, rows);
  }

  #markDirty(selectionOnly = false, lifecycleOnly = false): void {
    if (this.#disposed || this.#status !== "active") return;
    if (selectionOnly) this.#selectionPaint.pending = true;
    else {
      this.#lifecycleOnlyDirty = lifecycleOnly && (!this.#dirty || this.#lifecycleOnlyDirty);
      this.#dirty = true;
    }
    if (this.#scheduled !== null) return;
    this.#scheduled = Promise.resolve().then(() => {
      this.#scheduled = null;
      if (this.#disposed || (!this.#dirty && !this.#selectionPaint.pending)) return undefined;
      const result = this.#commitRender("render.scheduled");
      if (!result.ok) this.#captureFailure(result.error);
      return undefined;
    });
  }

  #markDirtyIfDynamic(): void {
    if (this.#selectionPaint.preservesFocus(this.#interaction.host, this.#output)) return;
    if (this.#dirty) return;
    if (this.#source !== null || this.#inputBindings.length > 0) this.#markDirty();
  }
  #commitRender(operation: string, root = this.#element): ComponentTestResult<ComponentTestOutput> {
    const active = this.requireActive(operation);
    if (!active.ok) return active;
    try {
      if (this.#selectionPaint.pending && !this.#dirty && root === this.#element) {
        this.#output = this.#selectionPaint.paint(
          this.#native,
          this.textSelection,
          this.#viewport,
          this.#interaction.host,
          this.#semanticTrace.snapshot(),
          this.#scroll,
        );
        return success(this.#output);
      }
      const previousFrame = this.#selectionPaint.clear();
      const sourceElement = this.#scroll.render(this.#source, root, this.#viewport);
      const requestedFocusedNodeId =
        this.#revision === 0n
          ? this.#options.focusedNodeId
          : this.#interaction.host.snapshot.focusedNodeId;
      const canonicalInputNodeIds = canonicalInputNodeIdsFor(
        sourceElement,
        {
          baseRevision: this.#output === null ? null : this.#revision,
          focusedNodeId: requestedFocusedNodeId,
          revision: this.#revision + 1n,
          sessionGeneration: this.#options.sessionGeneration ?? 1n,
          viewport: this.#viewport,
        },
        this.#native?.customSurfaceAdmission,
      );
      const element = this.#inputBindingManager.discover(sourceElement);
      this.#inputBindings = this.#inputBindingManager.bindings();
      this.#interaction?.setInputBindings(this.#inputBindings);
      const focusedNodeId = this.#inputBindingManager.resolveNodeId(
        requestedFocusedNodeId,
        canonicalInputNodeIds,
      );
      const prepare = (renderFocus: bigint | null | undefined) =>
        prepareComponentRender({
          element,
          baseRevision: this.#output === null ? null : this.#revision,
          focusedNodeId: renderFocus,
          inputSelection: this.#options.inputSelection,
          revision: this.#revision + 1n,
          sessionGeneration: this.#options.sessionGeneration ?? 1n,
          styleEnvironment: this.#options.styleEnvironment,
          styleState: this.#options.styleState,
          theme: this.#options.theme,
          themeProfileHash: this.#options.themeProfileHash,
          unicodeProfile: this.#options.unicodeProfile,
          viewport: this.#viewport,
          nativeAdmission: this.#native?.customSurfaceAdmission,
        });
      const prepared = prepareWithPredictedFocus(prepare, focusedNodeId);
      if (!prepared.ok)
        return this.captureError(operation, "component-test-render-failed", prepared.error);
      const native = this.#native;
      if (native === null) throw new Error("native component renderer is not initialized");
      const artifacts = mergeComponentTestKeymap(prepared.value.artifacts, this.#keymap);
      const { nativeCommit, projected } = this.#selectionPaint.commit(
        native,
        prepared.value,
        artifacts,
        this.#viewport,
        this.#options.performanceObserver,
        this.textSelection,
        this.#lifecycleOnlyDirty ? previousFrame : undefined,
      );
      const published = this.#interaction.host.replaceArtifacts(projected.artifacts);
      if (!published.ok) {
        return this.captureInteractionError(operation, published.error.code, published.error);
      }
      if (this.#revision === 0n && this.#options.focusedNodeId !== undefined) {
        const focused = this.#interaction.focus.focus(focusedNodeId ?? null);
        if (!focused.ok) {
          return this.captureInteractionError(operation, focused.error.code, focused.error);
        }
      }
      this.#selectionPaint.accept(this.#interaction.host.artifacts);
      this.#element = root;
      this.#revision += 1n;
      this.#dirty = false;
      this.#output = outputFor(
        projected.rendered,
        this.#semanticTrace.snapshot(),
        this.#interaction.host.snapshot.focusedNodeId,
        nativeCommit,
        this.#interaction.host.artifacts?.accessibility,
        prepared.value.semantic.styleLayoutApproximations,
      );
      this.#output = selectionOutput(this.#output, this.textSelection);
      this.#interaction.syncInputFocus();
      this.#scroll.record(nativeCommit.applied, artifacts);
      return success(this.#output);
    } catch (cause: unknown) {
      return this.captureError(operation, "component-test-render-failed", cause);
    }
  }
  #recordReceipt(receipt: InputInteractionReceipt): void {
    performanceInternal.recordPerformanceInput(this.#options.performanceObserver, receipt);
    this.#semanticTrace.recordReceipt(receipt);
    if (this.#output !== null) {
      this.#output = this.#semanticTrace.applyToOutput(
        this.#output,
        this.#interaction.host.snapshot.focusedNodeId,
      );
    }
  }

  private requireActive(operation: string): ComponentTestResult<null> {
    if (!this.#disposed && this.#status === "active") return success(null);
    if (this.#status === "failed" && this.#error !== null) return failure(this.#error);
    return failure(
      inputError(
        operation,
        ["an active component test renderer"],
        [this.#disposed ? "disposed" : this.#status],
        "create a new renderer before sending input",
        "component-test-disposed",
      ),
    );
  }

  private captureInteractionError(
    operation: string,
    received: string,
    cause: unknown,
  ): ComponentTestResult<never> {
    if (cause instanceof ComponentTestActionHandlerMissing) {
      return failure(
        errorRecord(
          "component-test-interaction-failed",
          operation,
          ["a registered semantic action handler"],
          [cause.commandId],
          'register the command in actions or actionRegistry, or set actionPolicy to "allow-unmanaged" for a render-only test',
          cause,
        ),
      );
    }
    return failure(
      errorRecord(
        "component-test-interaction-failed",
        operation,
        ["an interaction host accepting the user event"],
        [received],
        "repair the semantic interaction route and retry the event",
        cause,
      ),
    );
  }

  private captureError<Value>(
    operation: string,
    code: ComponentTestErrorCode,
    cause: unknown,
  ): ComponentTestResult<Value> {
    const error = errorRecord(
      code,
      operation,
      ["a component that renders a complete semantic and frame output"],
      [causeCode(cause)],
      "repair the component or interaction callback before retrying",
      cause,
    );
    this.#captureFailure(error);
    return failure(error);
  }

  #captureFailure(error: ComponentTestError): void {
    if (this.#disposed) return;
    this.#error = error;
    this.#dirty = false;
    if (this.#status !== "disposed") this.#status = "failed";
  }

  #disposeSubscriptions(): unknown[] {
    const causes: unknown[] = [];
    for (const unsubscribe of this.#sourceUnsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch (cause: unknown) {
        causes.push(cause);
      }
    }
    return causes;
  }

  #disposeConstructionResources(): void {
    this.#disposed = true;
    this.#status = "disposed";
    this.#dirty = false;
    const causes = this.#disposeSubscriptions();
    causes.push(...(this.#interaction?.disposeSubscriptions() ?? []));
    try {
      this.#layoutProbe.dispose();
      this.#native?.dispose();
    } catch (cause: unknown) {
      causes.push(cause);
    }
    if (this.#options.textSelection === undefined) this.textSelection.dispose();
    this.#options.performanceObserver?.dispose();
    this.#native = null;
    this.#inputBindingManager.dispose();
    try {
      this.#source?.dispose();
    } catch (cause: unknown) {
      causes.push(cause);
    }
    if (causes.length > 0) {
      const cause = causes.length === 1 ? causes[0] : new AggregateError(causes);
      this.#error = errorRecord(
        "component-test-interaction-failed",
        "render.create.cleanup",
        ["non-throwing renderer cleanup callbacks"],
        [causeCode(cause)],
        "repair cleanup callbacks before creating the renderer again",
        cause,
      );
    }
  }
}

export * from "./component-renderer-exports.ts";
