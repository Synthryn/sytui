const STALE_COMMIT_MESSAGE = "native commit is stale after a newer commit was applied";

/**
 * Whether native dropped a commit because a newer commit of the same session was already applied.
 * The newer commit is on screen; the dropped one is superseded, not lost output. A dropped full
 * frame asks for a fresh one rather than ending the app.
 */
export function isStaleCommitRefusal(cause: unknown): boolean {
  return cause instanceof Error && cause.message.includes(STALE_COMMIT_MESSAGE);
}
