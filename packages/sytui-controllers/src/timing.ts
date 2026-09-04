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

/** Routes that affect the cadence of decorative interaction work. */
export type InteractionRoute =
  | "local"
  | "remote"
  | "direct"
  | "pipe"
  | "ssh"
  | "tmux"
  | "zellij"
  | "screen"
  | "mosh"
  | "conpty"
  | "nested"
  | "bandwidth-constrained"
  | "unknown";

/** Host environment evidence used to derive one interaction timing policy. */
export interface InteractionEnvironment {
  readonly reducedMotion?: boolean;
  readonly route?: InteractionRoute;
}

/** Canonical timing policy shared by menus, tooltips, and similar surfaces. */
export interface InteractionTimingPolicy {
  readonly immediate: boolean;
  readonly reducedMotion: boolean;
  readonly route: InteractionRoute;
}

export function resolveInteractionTimingPolicy(
  environment: InteractionEnvironment = {},
): InteractionTimingPolicy {
  const route = environment.route ?? "unknown";
  const reducedMotion = environment.reducedMotion === true;
  return Object.freeze({
    immediate: reducedMotion || route === "bandwidth-constrained",
    reducedMotion,
    route,
  });
}

export function interactionDelay(
  delayMs: number,
  policy: InteractionTimingPolicy = resolveInteractionTimingPolicy(),
): number {
  return policy.immediate ? 0 : delayMs;
}
