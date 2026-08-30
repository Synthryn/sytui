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

export function requestNativeFacadeBackgroundDrain(options: {
  readonly disposed: () => boolean;
  readonly pending: () => boolean;
  readonly setPending: (pending: boolean) => void;
  readonly running: () => boolean;
  readonly setRunning: (running: boolean) => void;
  readonly drain: () => Promise<void>;
  readonly setTail: (tail: Promise<void>) => void;
  readonly recordError: (error: unknown) => void;
}): void {
  if (options.disposed()) return;
  options.setPending(true);
  if (options.running()) return;
  options.setRunning(true);
  const operation = drainNativeFacadeBackground(options);
  options.setTail(operation);
  void operation.catch(options.recordError);
}

async function drainNativeFacadeBackground(options: {
  readonly disposed: () => boolean;
  readonly pending: () => boolean;
  readonly setPending: (pending: boolean) => void;
  readonly setRunning: (running: boolean) => void;
  readonly drain: () => Promise<void>;
}): Promise<void> {
  try {
    while (options.pending() && !options.disposed()) {
      options.setPending(false);
      await options.drain();
    }
  } finally {
    options.setRunning(false);
  }
}
