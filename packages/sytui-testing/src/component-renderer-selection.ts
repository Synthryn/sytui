import * as performanceInternal from "./component-renderer-performance-internal.ts";
import type { MeasuredScrollContext } from "./component-renderer-measured-scroll.ts";
import { isDeepStrictEqual } from "node:util";
import type { SemanticEvent } from "@sytui/spec";
import { outputFor } from "./component-renderer-helpers.ts";
import {
  type NativeComponentRenderer,
  projectNativeComponentRender,
  type NativeComponentRenderRequest,
  type NativeComponentCommit,
} from "./component-renderer-native.ts";
import type {
  PreparedComponentRender,
  ComponentSemanticRender,
} from "./component-renderer-commit.ts";
import type {
  ComponentTestViewport,
  ComponentTestOutput,
  ComponentTestRendererOptions,
} from "./component-renderer-types.ts";
import { sameSelectionPresentationFrame } from "@sytui/jsx/_internal/semantic-projection";
import type {
  InputInteractionHost,
  InputKeyEvent,
  InputMouseEvent,
  NativeFrameSnapshot,
  NativeTextSelection,
} from "@sytui/host-node";
import { DEFAULT_UNICODE_PROFILE } from "@sytui/core";
import type { TextSelectionController } from "@sytui/controllers";

export function selectionCallbacks(
  controller: TextSelectionController,
  decision: (changed: boolean) => void,
): Readonly<{
  readonly onSelectionKey: (event: InputKeyEvent) => { readonly handled: boolean };
  readonly onSelectionPointer: (event: InputMouseEvent) => { readonly handled: boolean };
}> {
  return {
    onSelectionKey: (event) => {
      const result = controller.dispatchKeyboard(event);
      if (result.handled) decision(result.changed);
      return result;
    },
    onSelectionPointer: (event) => {
      const result = controller.dispatchPointer(event);
      if (result.handled) decision(result.changed);
      return result;
    },
  };
}

export function selectionRequest(
  controller: TextSelectionController,
): Readonly<{ readonly selection?: NativeTextSelection }> {
  const selection = controller.snapshot.selection;
  return selection === null ? {} : { selection };
}

export function selectionOutput(
  output: ComponentTestOutput,
  controller: TextSelectionController,
): ComponentTestOutput {
  return Object.freeze({ ...output, textSelection: controller.snapshot });
}

export function updateSelectionFrame(
  controller: TextSelectionController,
  commit: Readonly<{
    readonly applied: Readonly<{
      readonly nativeFrame?: ComponentTestOutput["native"]["applied"]["nativeFrame"];
    }>;
  }>,
  semantic: Pick<ComponentSemanticRender, "unicodeProfile">,
  presentationBaseline?: NativeFrameSnapshot,
): void {
  const frame = commit.applied.nativeFrame;
  if (frame === undefined) return;
  const profile = semantic.unicodeProfile ?? DEFAULT_UNICODE_PROFILE;
  if (frame.unicodeProfile !== profile) {
    throw new Error(
      `native selection frame Unicode profile ${frame.unicodeProfile} does not match ${profile}`,
    );
  }
  if (presentationBaseline !== undefined) {
    if (!sameSelectionPresentationFrame(presentationBaseline, frame))
      throw new Error("native selection repaint changed selectable content or geometry");
    if (controller.snapshot.dragging) return;
  }
  controller.setFrame(frame);
}

interface AcceptedSelectionPresentation {
  readonly prepared: PreparedComponentRender;
  readonly request: NativeComponentRenderRequest;
  readonly commit: NativeComponentCommit;
  readonly viewport: ComponentTestViewport;
  readonly artifacts: NonNullable<InputInteractionHost["artifacts"]>;
}

export class ComponentSelectionPresentation {
  pending = false;
  #handled = false;
  #performanceFrame: NativeFrameSnapshot | null = null;
  #performanceObserver: ComponentTestRendererOptions["performanceObserver"];
  #prepared: Readonly<{
    prepared: PreparedComponentRender;
    request: NativeComponentRenderRequest;
    commit: NativeComponentCommit;
    viewport: ComponentTestViewport;
  }> | null = null;
  #accepted: AcceptedSelectionPresentation | null = null;

  callbacks(
    controller: TextSelectionController,
    markDirty: () => void,
  ): ReturnType<typeof selectionCallbacks> {
    return selectionCallbacks(controller, (changed) => {
      this.#handled = true;
      if (changed) markDirty();
      else if (!controller.snapshot.dragging) {
        const frame = this.#accepted?.commit.applied.nativeFrame;
        if (frame !== undefined) controller.setFrame(frame);
      }
    });
  }

  preservesFocus(host: InputInteractionHost, output: ComponentTestOutput | null): boolean {
    const handled = this.#handled;
    this.#handled = false;
    return (
      handled &&
      output?.semantic.focusedNodeId === (host.snapshot.focusedNodeId?.toString(10) ?? null)
    );
  }

  clear(): NativeFrameSnapshot | undefined {
    const frame = this.#accepted?.commit.applied.nativeFrame;
    this.pending = false;
    this.#handled = false;
    this.#prepared = null;
    this.#accepted = null;
    return frame;
  }

  commit(
    native: NativeComponentRenderer,
    prepared: PreparedComponentRender,
    artifacts: NonNullable<InputInteractionHost["artifacts"]>,
    viewport: ComponentTestViewport,
    observer: ComponentTestRendererOptions["performanceObserver"],
    controller: TextSelectionController,
    lifecycleBaseline?: NativeFrameSnapshot,
  ): Readonly<{
    nativeCommit: NativeComponentCommit;
    projected: ReturnType<typeof projectNativeComponentRender>;
  }> {
    const semantic = prepared.semantic;
    const request: NativeComponentRenderRequest = {
      artifacts,
      element: semantic.element,
      nativeRoot: semantic.nativeRoot,
      scene: semantic.scene,
      syntheticNodeIds: semantic.syntheticNodeIds,
      targetIdentities: semantic.targetIdentities,
      unicodeProfile: semantic.unicodeProfile,
      themeProfileHash: semantic.themeProfileHash,
      theme: semantic.theme,
      styleEnvironment: semantic.styleEnvironment,
      viewport,
      collectPerformance: observer !== undefined,
    };
    const nativeCommit = native.commit({ ...request, ...selectionRequest(controller) });
    const frame = nativeCommit.applied.nativeFrame;
    updateSelectionFrame(
      controller,
      nativeCommit,
      semantic,
      lifecycleBaseline !== undefined &&
        frame !== undefined &&
        sameSelectionPresentationFrame(lifecycleBaseline, frame)
        ? lifecycleBaseline
        : undefined,
    );
    this.#performanceObserver = observer;
    this.#performanceFrame = performanceInternal.recordPerformanceCommit(
      observer,
      nativeCommit,
      this.#performanceFrame,
    );
    this.#prepared = { prepared, request, commit: nativeCommit, viewport };
    return {
      nativeCommit,
      projected: projectNativeComponentRender(semantic, artifacts, nativeCommit),
    };
  }

  accept(artifacts: InputInteractionHost["artifacts"]): void {
    const prepared = this.#prepared;
    this.#prepared = null;
    if (
      prepared === null ||
      prepared.commit.applied.nativeFrame === undefined ||
      artifacts === null
    )
      throw new Error("native component selection baseline is unavailable");
    this.#accepted = { ...prepared, artifacts };
  }

  private assertPaintOwner(
    accepted: AcceptedSelectionPresentation,
    viewport: ComponentTestViewport,
    host: InputInteractionHost,
  ): void {
    if (
      this.#accepted !== accepted ||
      accepted.viewport !== viewport ||
      accepted.artifacts !== host.artifacts
    )
      throw new Error("native component paint owner changed during notification");
  }

  paint(
    native: NativeComponentRenderer | null,
    controller: TextSelectionController,
    viewport: ComponentTestViewport,
    host: InputInteractionHost,
    trace: readonly SemanticEvent[],
    scroll: MeasuredScrollContext,
  ): ComponentTestOutput {
    const accepted = this.#accepted;
    if (
      accepted === null ||
      native === null ||
      accepted.viewport !== viewport ||
      accepted.artifacts !== host.artifacts
    )
      throw new Error("selection repaint has no current component owner");
    const previous = accepted.commit.applied.nativeFrame;
    if (previous === undefined) throw new Error("native selection baseline has no frame");
    const selection = selectionRequest(controller);
    this.pending = false;
    const commit = native.commit({ ...accepted.request, ...selection });
    const before = accepted.commit.applied.geometry,
      after = commit.applied.geometry;
    if (
      before === undefined ||
      after === undefined ||
      !isDeepStrictEqual(before.placements, after.placements) ||
      !isDeepStrictEqual(before.hitRegions, after.hitRegions) ||
      !isDeepStrictEqual(before.activeConditions, after.activeConditions)
    )
      throw new Error("native selection repaint changed interaction geometry");
    updateSelectionFrame(controller, commit, accepted.prepared.semantic, previous);
    this.assertPaintOwner(accepted, viewport, host);
    const performanceFrame = performanceInternal.recordPerformanceCommit(
      this.#performanceObserver,
      commit,
      this.#performanceFrame,
    );
    this.assertPaintOwner(accepted, viewport, host);
    this.#performanceFrame = performanceFrame;
    const projected = projectNativeComponentRender(
      accepted.prepared.semantic,
      accepted.prepared.artifacts,
      commit,
    );
    scroll.record(commit.applied, accepted.request.artifacts);
    this.#accepted = { ...accepted, commit };
    this.pending = !isDeepStrictEqual(selection, selectionRequest(controller));
    return selectionOutput(
      outputFor(
        projected.rendered,
        trace,
        host.snapshot.focusedNodeId,
        commit,
        host.artifacts?.accessibility,
        accepted.prepared.semantic.styleLayoutApproximations,
      ),
      controller,
    );
  }
}
