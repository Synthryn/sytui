import { startImmediate } from "../runtime/timers.ts";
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

export interface RenderSeries<Output> {
  readonly render: () => Promise<Output>;
  /** Consume the rerun request; it is not asked once the cap is reached. */
  readonly takeRerun: () => boolean;
  /** The series ended; returns whether a rerun request is still pending. */
  readonly retire: () => boolean;
  /** Continue the pending request in a new series. */
  readonly resume: () => void;
}

/**
 * Render a frame, then one more for each rerun request taken meanwhile, up to
 * the series cap. The invalidation a capped series leaves pending continues in
 * a new series once the event loop has turned, so waiters and input run.
 */
export async function runRenderSeries<Output>(series: RenderSeries<Output>): Promise<Output> {
  let output = await series.render();
  for (
    let frames = 1;
    frames < MAX_REQUEST_RENDER_SERIES_FRAMES && series.takeRerun();
    frames += 1
  ) {
    output = await series.render();
  }
  if (series.retire()) startImmediate(series.resume);
  return output;
}
