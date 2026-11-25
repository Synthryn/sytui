//! Refusal and disposal messages that hosts classify by text; the Node-API binding exports them
//! so no host spells them a second time.

/// Drainable refusal: the admission queue is full and the worker frees room as it drains.
/// Hosts retry it; keep it distinct from `RESIDENT_LIMIT_REFUSAL`.
pub const QUEUE_FULL_REFUSAL: &str = "native pending work queue is full";
/// Permanent refusal: the shared resident limit cannot admit the work.
///
/// Nothing could free
/// room. Admission reports it only when no pending, queued or executing work exists, so a
/// drain frees nothing (only presented and discarded bytes remain). Otherwise a refusal is
/// `QUEUE_FULL_REFUSAL`. Re-witnessing and worker reservations always report it: they cannot
/// be retried. Hosts must not retry it.
pub const RESIDENT_LIMIT_REFUSAL: &str = "native pending work exceeds shared resident limit";
/// Retryable disposal error raised when the session worker or the terminal restoration misses
/// its shutdown deadline; a later `dispose()` completes the shutdown.
pub const INCOMPLETE_DISPOSAL: &str =
    "native session shutdown did not complete before the shutdown deadline";
