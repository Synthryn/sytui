import type { NativeOrchestrator } from "@sytui/host-node";

export async function drainNativeFacadeAfterIdle(options: {
  readonly orchestrator: NativeOrchestrator | null;
  readonly disposed: () => boolean;
  readonly queueOutput: () => Promise<void>;
  readonly flushPublications: () => void;
  readonly assertHealthy: () => void;
  readonly recordError: (error: unknown) => void;
}): Promise<void> {
  const orchestrator = options.orchestrator;
  if (orchestrator === null || options.disposed()) return;
  try {
    await orchestrator.whenIdle();
    if (options.disposed()) return;
    await options.queueOutput();
    options.flushPublications();
    options.assertHealthy();
  } catch (error: unknown) {
    options.recordError(error);
  }
}
