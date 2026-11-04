/**
 * Frames one render request series writes before it settles. A source that
 * invalidates itself from every frame keeps a series going forever, and the
 * callers waiting on it (`start`, `whenIdle`) would never resume.
 */
const MAX_REQUEST_RENDER_SERIES_FRAMES = 8;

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
  if (series.retire()) setImmediate(series.resume);
  return output;
}
