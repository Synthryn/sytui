//! Refusal and disposal messages that hosts classify by text; the Node-API binding exports them
//! so no host spells them a second time.

/// Drainable refusal: the admission queue is full and the worker frees room as it drains.
/// Hosts retry it; keep it distinct from `RESIDENT_LIMIT_REFUSAL`.
pub const QUEUE_FULL_REFUSAL: &str = "native pending work queue is full";
/// Permanent refusal: the shared resident limit cannot admit the work, so hosts must not retry.
///
/// Admission reports it only when nothing is queued or executing, so a drain would free nothing;
/// re-witnessing and worker reservations always report it.
pub const RESIDENT_LIMIT_REFUSAL: &str = "native pending work exceeds shared resident limit";
/// Retryable disposal error raised when the session worker or the terminal restoration misses
/// its shutdown deadline; a later `dispose()` completes the shutdown.
pub const INCOMPLETE_DISPOSAL: &str =
    "native session shutdown did not complete before the shutdown deadline";
