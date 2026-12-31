import type {
  InputInteractionHost,
  NativeSessionHandle,
  NodeTerminalNativeInputResult,
} from "./host/index.ts";

import type { NativeFacadeRuntime } from "./native-facade-construction.ts";
import type { DirectInputHooks } from "./direct-event-types.ts";
import { retryWhileNativeBackpressured } from "./host/native-backpressure.ts";
import { holdResizeForFrame } from "./host/resize-hold.ts";

export interface NativeFacadeResizeOptions {
  readonly committedViewport: { columns: number; rows: number };
  readonly disposed: () => boolean;
  readonly disposing: () => boolean;
  readonly directEvents?: DirectInputHooks | undefined;
  readonly interaction: InputInteractionHost | undefined;
  readonly notifySourceCommit: (source: string) => void;
  /** The terminal was resized and back: its screen may be clobbered at the same size, so paint it all again. */
  readonly repaint: () => void;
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
  // The terminal's last reported size. A footer's viewport can stay the same while it changes.
  let reported = { columns: options.viewport.columns, rows: options.viewport.rows };
  // Reports may overlap; a refused one must not reach native after a newer size.
  let latest = 0;
  return async (columns, rows): Promise<NodeTerminalNativeInputResult | void> => {
    const request = (latest += 1);
    await Promise.resolve();
    await holdResizeForFrame(options.interaction);
    // An app that ends has no use for a new size, and must not fail for one that came too late.
    const ending = (): boolean => options.disposed() || options.disposing();
    const session = options.session();
    if (session === null) {
      if (ending()) return;
      throw new Error("native resize arrived before the native session started");
    }
    // A burst of resizes behind a slow worker can fill the native queue; a refused resize changes
    // nothing, so wait for the worker to drain and offer it again instead of failing the read.
    // A newer report supersedes this one: it resizes native and updates the viewport itself.
    let current: boolean;
    try {
      current = await retryWhileNativeBackpressured(
        () => request === latest && (session.resize(columns, rows), true),
        () => !options.disposed(),
      );
    } catch (cause: unknown) {
      if (ending()) return;
      throw cause;
    }
    if (!current) return;
    // Against the last size native took: a superseded report in between still clobbered the screen.
    const unchangedSize = reported.columns === columns && reported.rows === rows;
    reported = { columns, rows };
    const renderDimensions = options.renderDimensions?.() ?? { columns, rows };
    if (
      unchangedSize &&
      options.viewport.columns === renderDimensions.columns &&
      options.viewport.rows === renderDimensions.rows
    ) {
      options.repaint();
      return;
    }
    // A footer in a taller or shorter terminal has the same viewport and a new place, so it is
    // painted too.
    options.viewport.columns = renderDimensions.columns;
    options.viewport.rows = renderDimensions.rows;
    const viewportEpoch = options.viewportEpoch() + 1n;
    options.setViewportEpoch(viewportEpoch);
    options.committedViewport.columns = renderDimensions.columns;
    options.committedViewport.rows = renderDimensions.rows;
    options.setCommittedViewportEpoch(viewportEpoch);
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
  if (!runtime.started) Object.assign(runtime.committedViewport, { columns, rows });
  else runtime.source.invalidate?.("controller");
}
