pub(crate) fn messages() -> Option<usize> {
    std::env::var("SYTUI_BENCH_MESSAGES").ok().and_then(|value| value.parse().ok())
}

pub(crate) fn hold_clone() -> bool {
    std::env::var_os("SYTUI_BENCH_HOLD_CLONE").is_some()
}

pub(crate) fn clones() -> Option<u64> {
    std::env::var("SYTUI_BENCH_CLONES").ok().and_then(|value| value.parse().ok())
}
