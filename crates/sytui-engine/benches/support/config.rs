//! The only place the frame benchmark reads its environment.

/// `SYTUI_BENCH_MESSAGES`: transcript length.
pub(crate) fn messages() -> Option<usize> {
    std::env::var("SYTUI_BENCH_MESSAGES").ok().and_then(|value| value.parse().ok())
}

/// `SYTUI_BENCH_HOLD_CLONE`: hold a fork of the committed engine per frame.
pub(crate) fn hold_clone() -> bool {
    std::env::var_os("SYTUI_BENCH_HOLD_CLONE").is_some()
}

/// `SYTUI_BENCH_CLONES`: engine copies the `--stats` run measures.
pub(crate) fn clones() -> Option<u64> {
    std::env::var("SYTUI_BENCH_CLONES").ok().and_then(|value| value.parse().ok())
}
