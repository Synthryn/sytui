import { NativeRenderFeedbackDetector } from "./host/native-render-feedback.ts";
import type { FrameSource, SourceAppOptions } from "./host-source.ts";

// The facade renders the root outside the native orchestrator's reconcile, so the orchestrator's
// feedback detector never sees these renders.
export function observeRenderFeedback<State>(
  options: SourceAppOptions<State>,
): SourceAppOptions<State> {
  const { source, onRenderFeedbackLoop: report } = options;
  if (report === undefined) return options;
  const detector = new NativeRenderFeedbackDetector(report);
  const observed: FrameSource<State> = Object.freeze({
    getSnapshot: (): State => source.getSnapshot(),
    render: (state: State, context?: Parameters<FrameSource<State>["render"]>[1]) =>
      detector.render(() => source.render(state, context)),
    subscribe: (listener: () => void): (() => void) =>
      source.subscribe(() => {
        detector.sourceChanged();
        listener();
      }),
    direct: source.direct,
    ...(source.invalidate === undefined ? {} : { invalidate: source.invalidate.bind(source) }),
    ...(source.whenIdle === undefined ? {} : { whenIdle: source.whenIdle.bind(source) }),
    dispose: (): void => source.dispose(),
  });
  return { ...options, source: observed };
}
