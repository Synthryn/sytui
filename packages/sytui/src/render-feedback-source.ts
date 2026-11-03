import { NativeRenderFeedbackDetector, type NativeRenderFeedbackLoop } from "@sytui/host-node";
import type { AppSource } from "./public-types.ts";

/**
 * Report a render feedback loop for an app source. The facade renders the root
 * from the terminal host, outside the native orchestrator's reconcile, so the
 * orchestrator's detector never sees those renders; this wraps the source's
 * `render` and `subscribe` with the same detector instead.
 */
export function observeRenderFeedback<State>(
  source: AppSource<State>,
  report: ((loop: NativeRenderFeedbackLoop) => void) | undefined,
): AppSource<State> {
  if (report === undefined) return source;
  const detector = new NativeRenderFeedbackDetector(report);
  return Object.freeze({
    getSnapshot: (): State => source.getSnapshot(),
    render: (state: State, context?: Parameters<AppSource<State>["render"]>[1]) =>
      detector.render(() => source.render(state, context)),
    subscribe: (listener: () => void): (() => void) =>
      source.subscribe(() => {
        detector.sourceChanged();
        listener();
      }),
    ...(source.invalidate === undefined
      ? {}
      : {
          invalidate: source.invalidate.bind(source) as NonNullable<AppSource<State>["invalidate"]>,
        }),
    ...(source.whenIdle === undefined ? {} : { whenIdle: source.whenIdle.bind(source) }),
    dispose: (): void => source.dispose(),
  });
}
