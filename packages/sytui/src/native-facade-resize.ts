import type {
  InputInteractionHost,
  NativeSessionHandle,
  NodeTerminalNativeInputResult,
} from "@sytui/host-node";

import type { NativeRootCommitSource } from "./native-root.ts";
import type { NativeFacadeRuntime } from "./native-facade-construction.ts";
import type { DirectInputHooks } from "./direct-events.ts";

export interface NativeFacadeResizeOptions {
  readonly committedViewport: { columns: number; rows: number };
  readonly disposed: () => boolean;
  readonly disposing: () => boolean;
  readonly directEvents?: DirectInputHooks | undefined;
  readonly interaction: InputInteractionHost | undefined;
  readonly notifySourceCommit: (source: string) => void;
  readonly rootCommitSource: NativeRootCommitSource | undefined;
  readonly routeGeneration: string | undefined;
  readonly renderDimensions?: () => { readonly columns: number; readonly rows: number };
  readonly session: () => NativeSessionHandle | null;
  readonly setCommittedViewportEpoch: (epoch: bigint) => void;
  readonly setViewportEpoch: (epoch: bigint) => void;
  readonly viewport: { columns: number; rows: number };
  readonly viewportEpoch: () => bigint;
}

export function createNativeFacadeResizeHandler(
  options: NativeFacadeResizeOptions,
): (columns: number, rows: number) => Promise<NodeTerminalNativeInputResult | void> {
  return async (columns, rows): Promise<NodeTerminalNativeInputResult | void> => {
    await Promise.resolve();
    if (options.disposed() && !options.disposing()) {
      throw new Error("native facade bridge is disposed");
    }
    const session = options.session();
    if (session === null)
      throw new Error("native resize arrived before the native session started");
    session.resize(columns, rows);
    const renderDimensions = options.renderDimensions?.() ?? { columns, rows };
    if (
      options.viewport.columns === renderDimensions.columns &&
      options.viewport.rows === renderDimensions.rows
    ) {
      return;
    }
    options.viewport.columns = renderDimensions.columns;
    options.viewport.rows = renderDimensions.rows;
    const viewportEpoch = options.viewportEpoch() + 1n;
    options.setViewportEpoch(viewportEpoch);
    if (options.rootCommitSource !== undefined) {
      options.committedViewport.columns = renderDimensions.columns;
      options.committedViewport.rows = renderDimensions.rows;
      options.setCommittedViewportEpoch(viewportEpoch);
    }
    options.notifySourceCommit("physical-resize");
    options.directEvents?.cancelPointers();
    const interaction = options.interaction;
    if (interaction === undefined) return;
    const event = Object.freeze({
      type: "resize" as const,
      columns: renderDimensions.columns,
      rows: renderDimensions.rows,
      routeGeneration: options.routeGeneration ?? "0",
    });
    const result = await interaction.dispatchAsync(event);
    if (!result.ok) throw new Error(result.error.remedy);
    return Object.freeze({
      events: Object.freeze([event]),
      receipts: Object.freeze([result.value]),
    });
  };
}

/**
 * Apply a requested viewport. A terminal resize has already applied its size
 * and renders through its input receipt; a programmatic resize changes it here
 * and needs the next root publication, so the source is invalidated.
 */
export function applyNativeFacadeViewport<State>(
  runtime: NativeFacadeRuntime<State>,
  columns: number,
  rows: number,
): void {
  if (runtime.viewport.columns === columns && runtime.viewport.rows === rows) return;
  Object.assign(runtime.viewport, { columns, rows });
  runtime.viewportEpoch += 1n;
  if (runtime.rootCommitSource === undefined) runtime.orchestrator?.resize(columns, rows);
  else if (!runtime.started) Object.assign(runtime.committedViewport, { columns, rows });
  else runtime.source.invalidate?.("controller");
}
