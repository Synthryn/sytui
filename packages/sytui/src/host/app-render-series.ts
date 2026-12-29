import { startImmediate, startEngineTimer } from "../runtime/timers.ts";
import { isNativeOutputAbortCancellation } from "./native-output.ts";

/**
 * Frames one render request series writes before it settles. A source that
 * invalidates itself from every frame keeps a series going forever, and the
 * callers waiting on it (`start`, `whenIdle`) would never resume.
 */
const MAX_REQUEST_RENDER_SERIES_FRAMES = 8;

/**
 * Rebuild a render whose native root was aborted by a resize or by a newer commit. Every abort
 * comes from newer state, so there is no bound: the rebuild waits one turn for the burst that
 * aborted it to land and settles on the latest, however many resizes arrive.
 */
export async function retryAfterNativeAbort<Output>(
  render: () => Promise<Output>,
): Promise<Output> {
  for (;;) {
    try {
      return await render();
    } catch (cause: unknown) {
      if (!isNativeOutputAbortCancellation(cause)) throw cause;
      await new Promise<void>((resolve) => startImmediate(resolve));
    }
  }
}

/**
 * Run `first` once; when a resize aborts its native root before anything is written, settle on
 * `rebuild` instead. For a frame that follows routed input: the events were delivered already,
 * so the rebuild must not deliver them again.
 */
export async function rebuildAfterNativeAbort<Output>(
  first: () => Promise<Output>,
  rebuild: () => Promise<Output>,
): Promise<Output> {
  try {
    return await first();
  } catch (cause: unknown) {
    if (!isNativeOutputAbortCancellation(cause)) throw cause;
    return retryAfterNativeAbort(rebuild);
  }
}

/**
 * The frame after routed input, unless a frame since the read already covers it. The input was
 * delivered before the frame is built, so a frame whose root a resize aborted is rebuilt as a
 * plain refresh.
 */
export function renderInputFrame<Event, Output>(
  covered: () => boolean,
  events: readonly Event[],
  render: (reason: "input" | "refresh", events: readonly Event[]) => Promise<Output | null>,
): Promise<Output | null> {
  if (covered()) return Promise.resolve(null);
  return rebuildAfterNativeAbort(
    () => render("input", events),
    () => render("refresh", []),
  );
}

/** The shortest and longest rest between two frames of a sustained stream. */
const MIN_FRAME_REST_MS = 16;
const MAX_FRAME_REST_MS = 100;

/**
 * How long a stream rests after a frame that took `costMs`: as long as the frame, so input finds
 * the app free at least half the time, within bounds a reader does not notice.
 */
export function frameRest(costMs: number): number {
  return Math.min(MAX_FRAME_REST_MS, Math.max(MIN_FRAME_REST_MS, costMs));
}

export function restFor(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    startEngineTimer(resolve, delayMs);
  });
}

export interface RenderSeries<Output> {
  readonly render: () => Promise<Output>;
  /** Whether a rerun is requested; a frame drawn for input meanwhile takes the request with it. */
  readonly owesRerun: () => boolean;
  /** Waits between the frames of a sustained stream, outside the render queue. */
  readonly rest: (delayMs: number) => Promise<void>;
  /** Consume the rerun request; it is not asked once the cap is reached. */
  readonly takeRerun: () => boolean;
  /** The series ended; returns whether a rerun request is still pending. */
  readonly retire: () => boolean;
  /** Continue the pending request in a new series. */
  readonly resume: () => void;
}

/**
 * Render a frame, then one more for each rerun request taken meanwhile, up to
 * the series cap. The first rerun follows at once: it is the layout a mounted tree settles into.
 * Later ones are a stream, whose frames rest in between so that input is handled first. The invalidation a capped series leaves pending continues in
 * a new series once the event loop has turned, so waiters and input run.
 */
export async function runRenderSeries<Output>(series: RenderSeries<Output>): Promise<Output> {
  let output = await series.render();
  let rest = 0;
  for (
    let frames = 1;
    frames < MAX_REQUEST_RENDER_SERIES_FRAMES && series.owesRerun();
    frames += 1
  ) {
    if (rest > 0) await series.rest(rest);
    if (!series.takeRerun()) break;
    const started = performance.now();
    output = await series.render();
    rest = frameRest(performance.now() - started);
  }
  if (series.retire()) {
    if (rest > 0) await series.rest(rest);
    startImmediate(series.resume);
  }
  return output;
}
