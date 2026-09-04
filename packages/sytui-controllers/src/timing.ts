/** The minimal cancellable timer boundary shared by delayed interactions. */
export interface InteractionTimer {
  cancel(): void;
}

/** Host or deterministic-test scheduler for delayed interaction work. */
export interface InteractionScheduler {
  schedule(callback: () => void, delayMs: number): InteractionTimer;
}

/** The platform scheduler used when a host does not inject one. */
export const defaultInteractionScheduler: InteractionScheduler = Object.freeze({
  schedule(callback: () => void, delayMs: number): InteractionTimer {
    const handle = setTimeout(callback, delayMs);
    return { cancel: () => clearTimeout(handle) };
  },
});

/** A policy that removes decorative delay without removing required behavior. */
export interface InteractionTimingPolicy {
  readonly reducedMotion?: boolean;
  readonly remoteSession?: boolean;
}

export function interactionDelay(delayMs: number, policy: InteractionTimingPolicy = {}): number {
  return policy.reducedMotion === true || policy.remoteSession === true ? 0 : delayMs;
}
