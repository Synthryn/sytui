import type {
  NativeRenderBackend,
  NativeSessionHandle,
  NativeTerminalObservation,
} from "./host/index.ts";
import { startTimer, type Timer } from "./runtime/timers.ts";

/** Past the native pending-frame window (100 ms) that follows the first frame. */
const PENDING_FRAME_CHECK_MS = 150;
/** The native worker thread may not have consumed the reply yet when the read callback runs. */
const AFTER_READ_CHECK_MS: readonly number[] = [25, 250];

/**
 * Looks for the native backend upgrade without polling: one check past the pending frame, then a
 * bounded re-check after each read (a proof reply is a read), so an idle app never wakes.
 */
export function createBackendWatch(
  check: () => void,
  settled: () => boolean,
): Readonly<{ readonly afterFirstFrame: () => void; readonly afterRead: () => void }> {
  let timer: Timer | null = null;
  const run = (step: number): void => {
    timer = null;
    check();
    const delay = AFTER_READ_CHECK_MS[step];
    if (delay !== undefined && !settled()) arm(delay, step + 1);
  };
  const arm = (delay: number, step: number): void => {
    timer = startTimer(() => run(step), delay, { unref: true });
  };
  return Object.freeze({
    afterFirstFrame: (): void => {
      timer?.cancel();
      arm(PENDING_FRAME_CHECK_MS, AFTER_READ_CHECK_MS.length);
    },
    afterRead: (): void => {
      check();
      if (timer === null && !settled()) arm(AFTER_READ_CHECK_MS[0] ?? 0, 1);
    },
  });
}

/** A proof that settles on cells changes no backend, so no commit reports it: calls `onChange` then. */
export function createCellSettleWatch(onChange: () => void): (unavailable: boolean) => void {
  let last = false;
  return (unavailable) => {
    if (unavailable === last) return;
    last = unavailable;
    onChange();
  };
}

interface BackendRepaintOptions {
  readonly bridge: Readonly<{
    readonly disposed: boolean;
    readonly session: NativeSessionHandle | null;
    readonly whenIdle: () => Promise<void>;
    readonly forceNativeFullFrameAfterNextRoot: () => void;
  }>;
  readonly app: Readonly<{
    readonly snapshot: Readonly<{ readonly state: string }>;
    readonly invalidate: () => Promise<unknown>;
  }>;
  readonly onObserved: (observed: NativeTerminalObservation) => void;
  readonly onError: (cause: unknown) => void;
}

function paintedForCurrentRoute(observed: NativeTerminalObservation): boolean {
  return (
    observed.paintedBackend === observed.renderBackend &&
    observed.paintedReuploadGeneration === observed.graphicsReuploadGeneration
  );
}

/** Repaints the page in full when the native route changed and no frame has painted it since. */
export function createBackendRepaint({
  bridge,
  app,
  onObserved,
  onError,
}: BackendRepaintOptions): Readonly<{
  readonly check: () => void;
  readonly rendersKitty: () => boolean;
}> {
  // A session starts on cells with no reuploads: the first frame is painted before any startup
  // probe reply is read, so the proof that follows (a backend or generation change) repaints it.
  let renderedBackend: NativeRenderBackend = "cell";
  let renderedReuploads = "0";
  let repaint: Promise<void> | null = null;
  const check = (): void => {
    const session = bridge.session;
    if (bridge.disposed || session === null || app.snapshot.state !== "active") return;
    const observed = session.terminalObservation?.call(session) ?? null;
    if (observed === null) return;
    const { renderBackend: backend, graphicsReuploadGeneration: reuploads } = observed;
    onObserved(observed);
    // A change during a repaint is looked at again when that repaint has settled.
    if (repaint !== null) return;
    if (backend === renderedBackend && reuploads === renderedReuploads) return;
    renderedBackend = backend;
    renderedReuploads = reuploads;
    if (paintedForCurrentRoute(observed)) return;
    repaint = bridge
      .whenIdle()
      .then(async () => {
        if (bridge.disposed || bridge.session !== session) return undefined;
        if (app.snapshot.state !== "active") return undefined;
        // A full frame that was under way may have painted the page for this route already.
        const latest = session.terminalObservation?.call(session) ?? null;
        if (latest !== null && paintedForCurrentRoute(latest)) return undefined;
        bridge.forceNativeFullFrameAfterNextRoot();
        await app.invalidate();
        return undefined;
      })
      .catch(onError)
      .finally(() => {
        repaint = null;
        check();
      });
  };
  return Object.freeze({ check, rendersKitty: () => renderedBackend === "kitty" });
}
